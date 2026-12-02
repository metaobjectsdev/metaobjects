- **C#, Java and Kotlin: `gen` and `verify` refuse generated output that does not parse.** As the
  TypeScript and Python ports already do, every emitted `.cs`, `.java` and `.kt` file is parsed
  (Roslyn's `CSharpSyntaxTree.ParseText`, the JDK's `javac` parser, the Kotlin compiler's PSI
  parser; no compilation and no classpath) before it is written or compared, and a file that does
  not parse fails the run with `ERR_GEN_SYNTAX`, naming the file, the generator and the first
  error's line and column. In C# nothing from the run is written; in Java and Kotlin the broken
  file is not written and the run fails before the hash manifest is. Valid output is unchanged.
  `MetaObjects.Codegen` (and so the `dotnet meta` tool) now depends on `Microsoft.CodeAnalysis.CSharp`,
  and `metaobjects-codegen-kotlin` on `kotlin-compiler-embeddable`. On a bare JRE, which has no Java
  parser, `gen` and `verify` fail with `ERR_GEN_SYNTAX` naming the missing JDK: run the build on a
  JDK.
