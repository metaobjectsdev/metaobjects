- **`meta init --with-plain-contracts`: a scaffold for a package that ships no added dependency.** This
  is the one new `init` flag in this patch. It wires `plainContracts()` into a target of its own
  (`runtime: false`), declares the MetaObjects packages in `devDependencies` only, and adds no ORM, zod,
  runtime package or database driver. TypeScript only. See
  [Business rules](docs/features/business-rules.md#contracts-with-no-run-time-dependency-typescript).
