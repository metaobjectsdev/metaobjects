- **`meta init --contract-only`: a scaffold for a package that ships no added dependency.** It wires
  `plainContracts()` into a target of its own (`runtime: false`), declares the MetaObjects packages in
  `devDependencies` only, and adds no ORM, zod, runtime package or database driver. The target sets the
  new `zeroDependency: true`, and `meta verify --codegen` then fails, naming the file and the import,
  when a generated file in it imports a package at run time. Any target may set it; one that does not is
  not checked. See
  [Business rules](docs/features/business-rules.md#contracts-with-no-run-time-dependency-typescript).
