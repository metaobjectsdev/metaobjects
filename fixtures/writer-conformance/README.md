# Writer conformance

The shared cases for the code writer every port's generators write through
([ADR-0063](../../spec/decisions/ADR-0063-generators-own-layout.md)). The contract and the case
format are in [`spec/code-writer.md`](../../spec/code-writer.md).

- `cases/*.json` with `"dialect": "core"` pin the language-neutral core: indentation, blocks,
  blank-line requests, snippets, fit-or-break lists, line endings and the error codes. Every
  port's writer runs them with the options the case states.
- Cases with a language dialect (`"dialect": "typescript"`, `"java"`, `"kotlin"`, `"python"`, `"csharp"`, `"rust"`) pin that
  language's writer: import or `using` collection and ordering, doc comments and its defaults. A
  runner runs the `core` cases and its own dialect's, and skips the others by name.

Runners:

- TypeScript, `server/typescript/packages/codegen-ts/test/writer-conformance.test.ts` (`core` and `typescript`).
- Java, `server/java/codegen-base/src/test/java/com/metaobjects/generator/writer/WriterConformanceTest.java` (`core` and `java`).
- Kotlin, `server/java/codegen-kotlin/src/test/kotlin/com/metaobjects/generator/kotlin/writer/KotlinWriterConformanceTest.kt` (`core` and `kotlin`).
- Python, `server/python/tests/codegen/test_writer_conformance.py` (`core` and `python`).
- Rust, `server/rust/metaobjects-codegen/tests/writer_conformance.rs` (`core` and `rust`).
- C#, `server/csharp/MetaObjects.Codegen.Tests/WriterConformanceTests.cs` (`core` and `csharp`).

The `kotlin` ops are `package` (a name), `use` (a name), `useAs` (a name, then the alias),
`header` and `doc` (lines) and `reopen` (parts), beside the core ops. A `kotlin` case takes the
dialect's defaults unless it states options.

The `csharp` ops are `header` (lines), `using`, `usingStatic` (a namespace or type), `usingAlias`
(alias, target), `docSummary` (lines) and `braced` (a head, then the ops written inside the
block), beside the core ops. A `csharp` list may state `"trailingComma": false`, the C# writer's
`Piece.Args`. A `csharp` case may state
`"options": {"usingOrder": "sorted"}`; the default order is the order the generator named them.

The `rust` ops are `use` (a path, then the names), `doc` and `prose` (one text each),
`docBreak` and `assign` (a head, then parts), beside the core ops. A `rust` case states no
options and takes the dialect's defaults. Every `rust` case's expected output is unchanged by
`rustfmt` (edition 2021) under the `rustfmt.toml` every generated crate carries
(`RUSTFMT_TOML` in the Rust writer): rustfmt is the oracle, since generated Rust is held to it.
