# `@appendOnly`: unchanged for objects without it (ADR-0074)

Two models that differ in one attribute:

- `without/meta.ledger.json` declares `Entry` (with a `status` lifecycle transition `send`) and
  `Note` without `@appendOnly`.
- `with/meta.ledger.json` adds `"@appendOnly": true` on `Entry` and leaves `Note` untouched.

Every language port runs this pair to prove two things:

1. `Note` (an object without `@appendOnly`) emits byte-identical code on both sides.
2. `Entry` keeps its reads and its create, and loses its generated update, delete, upsert-that-updates
   and lifecycle transition (`send`) in every language.
   - In TypeScript, `routes` and `routes-hono` refuse, because each mounts update and delete of its own.
   - `meta migrate` builds the same `SchemaSnapshot` on both sides.

| Port | Test |
|---|---|
| TypeScript | `server/typescript/packages/cli/test/unit/append-only-inert.test.ts` |
| C# | `server/csharp/MetaObjects.Codegen.Tests/AppendOnlyTests.cs` |
| Java | `server/java/codegen-spring/src/test/java/com/metaobjects/generator/spring/SpringAppendOnlyTest.java` |
| Kotlin | `server/java/codegen-kotlin/src/test/kotlin/com/metaobjects/generator/kotlin/KotlinAppendOnlyTest.kt` |
| Python | `server/python/tests/codegen/test_append_only.py` |
| Rust | `server/rust/metaobjects-codegen/tests/append_only.rs` |
