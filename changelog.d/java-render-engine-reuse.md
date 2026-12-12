- **Java: rendering a stored template is many times faster, with the same output.** `Renderer` built
  a Mustache engine for every render, so each one compiled its template again and searched the
  payload for every name again. Renders of a template given by `ref` now share one engine per output
  format, which keeps the compiled template and the lookups each tag has made, a name that is not
  there included. On a benchmark prompt of 40 sections, CPU per render went from 3.3 ms to 0.07 ms;
  a replay of 6,517 real prompts went from 16.0 s to 2.1 s on the first draft of this change. Output
  is byte-identical, a variable missing from the payload still raises on every render, and a
  `Renderer` is safe to use from several threads. The engine holds at most 256 compiled templates
  per format. A template given inline is still compiled per render. Kotlin runs on the same
  renderer.
