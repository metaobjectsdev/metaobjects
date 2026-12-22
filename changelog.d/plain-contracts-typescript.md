- **TypeScript: contracts with no run-time dependency.** The new generator `plainContracts()` (stable
  name `plain-contracts`, ejectable) writes an interface and a `parse<Name>()` validator for each
  entity, projection, value object and discriminator base, and no generated file imports a package.
  The parsers enforce the rules the Zod contracts enforce and list every problem with its path; a
  differential test holds the two to the same verdict. `nullable` and `nullableItems` name members sent
  as `null` rather than left out. Opt-in: no existing generator's output changes. See
  [Business rules](docs/features/business-rules.md#contracts-with-no-run-time-dependency-typescript).
