- **YAML loaders (Java, Kotlin, C#): whole numbers wider than 64 bits stay numbers instead of
  silently turning into text.** Previously, an unquoted YAML integer larger than 64 bits fell back
  to a string in Java, Kotlin, and C# while staying a number in TypeScript, Python, and Rust. All
  ports now emit the same unquoted JSON number for large whole numbers, pinned by the shared
  `yaml-large-integer` fixture; numbers that fit in 64 bits are unchanged.
