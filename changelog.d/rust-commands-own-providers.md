- **Your own vocabulary in Rust commands, and checked links in Java and Kotlin code.**
  `cargo meta gen` and `cargo meta verify` now load a project's own metamodel providers. They live
  in the `codegen/` crate the project owns: `cargo meta eject --provider` writes it, and an
  existing one passes them with `metaobjects_cli::owned_main_with_providers(generators, providers)`.
  A crate without providers builds and generates as before, and an unknown word in a project with
  no provider now also says where one goes. In Java and Kotlin, a provider declares a checked link
  on its own attribute with `.ofType("string").references("constant")`; a value that names nothing
  is `ERR_REF_UNRESOLVED`, one that names another kind of node is `ERR_REF_WRONG_KIND`. Guide:
  [Extending with providers](docs/features/extending-with-providers.md). In the Rust library,
  `GenContext` gains `registry`, which a hand-built context must now set.
