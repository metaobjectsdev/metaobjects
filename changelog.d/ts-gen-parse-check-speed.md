- **TypeScript: `meta gen` takes about half the time, with the same output.** Before it writes, `gen`
  parses every emitted TypeScript file, and `meta verify --codegen` does the same. That check ran
  Babel's whole transform and threw the result away. It now stops once the file is parsed. A
  generation of 944 objects (5,665 files) on a shared, loaded machine went from 28-40 s to 14-19 s,
  byte-identical. Output that does not parse is still refused, with the same message. One verdict
  changes: a namespace that exports a `let` or `var` (`namespace N { export let x }`) is valid
  TypeScript that the old check refused, and it is now accepted.
