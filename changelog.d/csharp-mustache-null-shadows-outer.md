- **csharp: a present `null` inner field in a Mustache template now hides an outer field of the same name.**
  In C# (`MetaObjects.Render`), a section or list item carrying a `null` field now renders empty for
  `{{x}}` and falsy for `{{#x}}`/`{{^x}}` instead of falling through to the outer context's value,
  matching TypeScript, Java, Kotlin, Python, and Rust while keeping fallthrough for absent keys and
  dotted names whose first segment is `null`.
