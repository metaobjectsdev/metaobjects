- **C#: prompts render and XML replies are read several times faster, with the same output.**
  `Renderer` built a Mustache engine and parsed its template again for every render, and reading an
  XML reply compiled the pattern for each tag again at each lookup. Renders now share one engine per
  output format, which keeps the templates it parsed, and replies share the compiled patterns. Over
  the 24 render conformance cases, median CPU went from 0.38 ms to 0.13 ms; over the 20 XML reply
  cases, from 0.52 ms to 0.09 ms. Output is byte-identical, a missing variable still raises on every
  render, partials are read from the provider on every render, and both are safe to use from several
  threads. Each cache holds at most 256 entries.
