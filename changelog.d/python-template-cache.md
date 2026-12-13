- **Python: rendering a template again no longer parses it again, with the same output.** A template that
  loops over 40 items renders about 7 times faster with Jinja (about 0.7 ms to 0.1 ms) and about 1.1 times
  with Mustache. Small templates gain more, because parsing was most of their cost: over the shared test
  cases, Jinja is 16 to 31 times faster (1.1-1.4 ms to 35-82 µs) and Mustache 2 to 4 times (31-38 µs to
  10-14 µs). Every render parsed its template and each partial, and a Jinja render also built a new engine
  and compiled them. The parsed and compiled forms are now kept by template text, at most 256 of each, and
  there is one Jinja engine per output format. Renders are safe to run from several threads, and the
  provider and payload are still each render's own.
