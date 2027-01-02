- **render (Python and C#): Mustache interpolations print booleans as lowercase `true` and `false`
  across all six ports.** Python's `renderer.py` no longer skips `False` as empty when printing a
  field (`{{flag}}` / `{{{flag}}}` now prints `false`, while `{{#flag}}` sections remain closed).
  C#'s `MetaObjects.Render` (`Renderer.cs`) now prints interpolated booleans (`bool` and boolean
  `JsonElement` values across dictionaries, typed payload objects, and lists) as lowercase `true` /
  `false` instead of .NET's `True` / `False`, matching TypeScript, Java, Kotlin, Rust, and Python
  (existing C# templates that interpolate booleans change output from `True`/`False` to
  `true`/`false`; numbers, dates, and section truthiness are unchanged). Gated cross-port by the
  new `render-boolean-printing` fixture in `fixtures/render-conformance/`.
