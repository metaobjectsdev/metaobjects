- **C#: prompts render and XML replies are read several times faster, with the same output.**
  `Renderer` built a Mustache engine and parsed its template again for every render, and reading an
  XML reply compiled the pattern for each tag again at each lookup. Renders now share one engine per
  output format, which keeps the templates it parsed, and replies share the compiled patterns.
  The figures are library CPU in one warm process. Summed over the 24 render conformance cases, median
  CPU of whole `Renderer.Render` calls went from 0.38 ms to 0.13 ms; summed over the 20 XML reply
  cases, median CPU of whole reply-extract calls went from 0.52 ms to 0.09 ms. `dotnet` start and
  compile time are not included, so a whole command gains less. Output is byte-identical, a missing variable
  still raises on every render, partials are read from the provider on every render, and both are
  safe to use from several threads. Each cache holds at most 256 entries.
