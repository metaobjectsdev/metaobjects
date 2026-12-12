- **TypeScript: `meta gen` takes about half the time, with the same output.** Before it writes, `gen`
  parses every emitted TypeScript file, and `meta verify --codegen` does the same. That check ran
  Babel's whole transform and threw the result away. It now stops once the file is parsed. A
  generation of 944 objects (4,386 files) went from about 10.5 s to about 5.5 s, byte-identical.
  Output that does not parse is still refused, with the same message.
