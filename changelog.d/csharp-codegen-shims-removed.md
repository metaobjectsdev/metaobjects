- **C#: the obsolete codegen shims are removed.** `ValueObjectNames.Names` (marked `[Obsolete]`;
  use `ValueObjectNames.TypeName`) and the string-building forms of `XmlDocBuilder` (`AppendTo`,
  `Indent`, `Prepend`; use `WriteTo` with the code writer) are gone. Generated output is unchanged.
