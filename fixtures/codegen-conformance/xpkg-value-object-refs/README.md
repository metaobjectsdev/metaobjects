# `xpkg-value-object-refs/` — one file meets two same-named types from two packages

One metadata input every port's codegen test loads. Nothing is renamed: each
object keeps its short name in its own package, so the generated code that meets two of them
must tell them apart without a rename.

| Object | Package | Meets |
|---|---|---|
| `Host` (entity) | `acme::app` | `acme::alpha::Note` (`fromAlpha`) and `acme::beta::Note` (`fromBeta`, an array; `byKey`, a map) — the routes' and the entity's value-object types |
| `Summary` (a stored-procedure read model) | `acme::app` | its own arguments object, `acme::alpha::Summary` — the callable wrapper names both |

A port that writes every package into one namespace or module directory refuses this model
with `ERR_NAME_COLLISION` (two `Note`s, two `Summary`s); the corpus is run with the packages
kept apart — C# by default (each package is its own namespace), TypeScript and Python `outputLayout: "package"` (opt-in; the default is `flat`). With them apart, every
generated file that names one of the pair must name it unambiguously:

- **C#:** every generated file names a type of another namespace `global::`-qualified (a bare
  `Note` or `Summary` under `using`s of both namespaces is `CS0104`).
- **TypeScript:** a file that imports both binds each under a package-qualified local alias
  (`import type { Note as AcmeAlphaNote }`).
- **Java:** output is keyed by package, so each package is its own Java package. A file that meets both
  writes each fully qualified (`acme.alpha.Note`), never a single-type import of either; a bare `Note` is
  only legal where the file declares it.
- **Kotlin:** each package is its own Kotlin package. A file imports at most one of the pair and writes the
  other fully qualified (`acme.beta.Note`); a bare name is only legal for a type the file declares, imports
  by that name, or finds in its own package.
- **Python:** a module that imports both binds each under a package-qualified alias
  (`from ..alpha.Note import Note as AcmeAlphaNote`). The Python runner has no callable wrapper
  to check (no stored-procedure callable generator ships in this port), so `Summary` is met only
  as the projection beside the value object of the same name; it imports the generated
  package (the router tier, which needs FastAPI, is left to the api-contract lane) and runs
  ruff `F821,F822,F811,E9` over every module.

The C# runner compiles every file except the routes (which need the ASP.NET Core shared
framework, see `CodegenCompileConformanceTests`) and asserts the routes' type references. The Java and
Kotlin runners compile every file except the controller (which needs Spring, see their
`CodegenCompileConformanceTest`) and assert the controller's type references as text.
