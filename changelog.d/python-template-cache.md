- **Python: rendering a template again is about 60 times faster with Jinja and 2.6 times with
  Mustache, with the same output.** Every render parsed its template and each partial, and a Jinja
  render also built a new engine and compiled them. The parsed and compiled forms are now kept by
  template text, at most 256 of each, and there is one Jinja engine per output format. Over the
  shared cases a Jinja render went from about 1.1 ms to 0.02 ms, and a Mustache render from about
  25 µs to 9 µs. Renders are safe to run from several threads, and the provider and payload are
  still each render's own.
