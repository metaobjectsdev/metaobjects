- **Python: rendering a template again is 16 to 31 times faster with Jinja and 2 to 4 times with
  Mustache, with the same output.** Every render parsed its template and each partial, and a Jinja
  render also built a new engine and compiled them. The parsed and compiled forms are now kept by
  template text, at most 256 of each, and there is one Jinja engine per output format. Over the
  shared cases a Jinja render went from 1.1-1.4 ms to 35-82 µs, and a Mustache render from
  31-38 µs to 10-14 µs. Renders are safe to run from several threads, and the provider and payload are
  still each render's own.
